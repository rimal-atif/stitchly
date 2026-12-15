import AuditLog from '../models/AuditLog.js';
import ApiError from '../utils/ApiError.js';

/*
 * Writes one audit record (Milestone 5). Never throws: an audit failure is logged and must not undo or block the
 * business action it describes. Callers pass only ids, order numbers and short summaries — no personal details.
 */
export const SYSTEM_ACTOR = Object.freeze({ actorType: 'system', actorName: 'Stitchly automation' });

export const actorOf = (admin) => (admin ? { actorType: 'admin', actor: admin._id, actorName: String(admin.name || 'Admin').slice(0, 80) } : SYSTEM_ACTOR);

export const audit = async ({ action, actor = SYSTEM_ACTOR, targetType = '', targetId = '', targetLabel = '', customer, summary = '', details, outcome = 'success' } = {}) => {
  try {
    await AuditLog.create({ action, ...actor, targetType, targetId: String(targetId || ''), targetLabel: String(targetLabel || '').slice(0, 80), outcome, ...(customer ? { customer: customer?._id || customer } : {}), summary: String(summary).slice(0, 500), details });
  } catch (err) {
    console.error(`[audit] could not record ${action}:`, err.message);
  }
};

/*
 * For a change that must never happen without a trace: the record is written FIRST (outcome "started", this throws when
 * it cannot be saved, so nothing is changed) and completed with the result afterwards (throws as well).
 */
export const startAudit = async ({ action, actor, targetType = '', targetId = '', targetLabel = '', customer, summary = '', details }) =>
  (await AuditLog.create({ action, ...actor, targetType, targetId: String(targetId || ''), targetLabel: String(targetLabel || '').slice(0, 80), outcome: 'started', ...(customer ? { customer } : {}), summary: String(summary).slice(0, 500), details }))._id;

export const finishAudit = async (id, { outcome, summary, details }) => {
  const saved = await AuditLog.findOneAndUpdate({ _id: id, outcome: 'started' }, { $set: { outcome, summary: String(summary).slice(0, 500), details } }, { runValidators: true }).lean();
  if (!saved) throw new Error('audit record not found');
};

export const toAuditView = (a) => ({
  id: String(a._id),
  action: a.action,
  actorType: a.actorType,
  actorName: a.actorName,
  targetType: a.targetType,
  targetId: a.targetId,
  targetLabel: a.targetLabel,
  outcome: a.outcome || 'success', // records written before this field existed were all successful changes
  summary: a.summary,
  details: a.details ?? null,
  createdAt: a.createdAt,
});

/*
 * A change the server refused because of the current data (409: stock changed meanwhile, category still in use, …) or
 * that broke unexpectedly. Wrong input (400) and unknown ids (404) are not recorded: no change was really attempted.
 */
const worthRecording = (err) => {
  if (err instanceof ApiError) return err.statusCode === 409 || err.statusCode >= 500;
  return !['ValidationError', 'CastError', 'MulterError'].includes(err?.name);
};

/**
 * Runs an admin change; when it fails in a way worth knowing about, records ONE "failed" entry and rethrows.
 * `entry` is the same object audit() takes. The successful change is audited by the service itself, with its values.
 */
export const auditFailures = async (entry, run) => {
  try {
    return await run();
  } catch (err) {
    if (worthRecording(err)) {
      const known = err instanceof ApiError;
      await audit({
        ...entry,
        outcome: 'failed',
        summary: known ? `Not saved: ${err.message}` : 'Not saved: unexpected error',
        details: { code: known ? err.details?.code || err.statusCode : 'ERROR' },
      });
    }
    throw err;
  }
};

const comparable = (v) => {
  if (v === undefined || v === null) return null;
  if (Array.isArray(v)) return v.map(String).join(', ');
  return typeof v === 'object' ? String(v) : v; // an ObjectId
};
const short = (v) => (typeof v === 'string' && v.length > 120 ? `${v.slice(0, 117)}...` : v);

/**
 * Before/after of the listed fields that really changed: [{ field, from, to }].
 * `opaque` fields (long or free text) are listed without their content.
 */
export const changesBetween = (before, after, fields, { opaque = [] } = {}) => {
  const changes = [];
  for (const field of fields) {
    const from = comparable(before?.[field]);
    const to = comparable(after?.[field]);
    if (from === to || ((from ?? '') === '' && (to ?? '') === '')) continue;
    changes.push(opaque.includes(field) ? { field, changed: true } : { field, from: short(from), to: short(to) });
  }
  return changes;
};

const shown = (v) => (v === null || v === undefined || v === '' ? 'none' : v);
export const describeChanges = (changes) =>
  changes.map((c) => (c.changed ? `${c.field} changed` : `${c.field}: ${shown(c.from)} → ${shown(c.to)}`)).join('; ');
