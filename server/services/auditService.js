import AuditLog from '../models/AuditLog.js';

/*
 * Writes one audit record (Milestone 5). Never throws: an audit failure is logged and must not undo or block the
 * business action it describes. Callers pass only ids, order numbers and short summaries — no personal details.
 */
export const SYSTEM_ACTOR = Object.freeze({ actorType: 'system', actorName: 'Stitchly automation' });

export const actorOf = (admin) => (admin ? { actorType: 'admin', actor: admin._id, actorName: String(admin.name || 'Admin').slice(0, 80) } : SYSTEM_ACTOR);

export const audit = async ({ action, actor = SYSTEM_ACTOR, targetType = '', targetId = '', targetLabel = '', customer, summary = '', details } = {}) => {
  try {
    await AuditLog.create({ action, ...actor, targetType, targetId: String(targetId || ''), targetLabel, ...(customer ? { customer: customer?._id || customer } : {}), summary: String(summary).slice(0, 500), details });
  } catch (err) {
    console.error(`[audit] could not record ${action}:`, err.message);
  }
};

export const toAuditView = (a) => ({
  id: String(a._id),
  action: a.action,
  actorType: a.actorType,
  actorName: a.actorName,
  targetType: a.targetType,
  targetId: a.targetId,
  targetLabel: a.targetLabel,
  summary: a.summary,
  details: a.details ?? null,
  createdAt: a.createdAt,
});
