import mongoose from 'mongoose';

/*
 * Audit trail for admin automation (Milestone 5): automatic order confirmations, failed verifications,
 * flagged exceptions, admin resolutions/dismissals, setting changes, manual order status changes, and every admin
 * change to products, categories, stock, shipping details and reviews.
 * Records whether the action was automatic (system) or manual (admin). Never stores passwords, tokens,
 * addresses, phone numbers or e-mail addresses — only ids, order numbers and short summaries.
 */
export const AUDIT_ACTOR_TYPES = ['system', 'admin'];
// started: written before a confirmed assistant action runs and completed afterwards. One that stays "started" means the
// server stopped in between, so the record shows that the result has to be checked.
export const AUDIT_OUTCOMES = ['success', 'failed', 'started'];

const auditLogSchema = new mongoose.Schema(
  {
    action: { type: String, required: true, trim: true, maxlength: 60 }, // e.g. order.auto_confirmed
    actorType: { type: String, enum: AUDIT_ACTOR_TYPES, required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    actorName: { type: String, default: '', maxlength: 80 },
    outcome: { type: String, enum: AUDIT_OUTCOMES, default: 'success' }, // failed = the change was refused or broke; nothing was saved
    targetType: { type: String, default: '', maxlength: 30 }, // order | alert | setting | product | category | review
    targetId: { type: String, default: '', maxlength: 40 },
    targetLabel: { type: String, default: '', maxlength: 80 }, // order number, setting key
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User' }, // the order's customer (id only), for per-customer history
    summary: { type: String, default: '', maxlength: 500 },
    details: { type: mongoose.Schema.Types.Mixed },
  },
  { timestamps: { createdAt: true, updatedAt: false } }
);

auditLogSchema.index({ createdAt: -1 });
auditLogSchema.index({ action: 1, createdAt: -1 });
auditLogSchema.index({ targetType: 1, targetId: 1, createdAt: -1 });
auditLogSchema.index({ customer: 1, createdAt: -1 });

const AuditLog = mongoose.model('AuditLog', auditLogSchema);
export default AuditLog;
