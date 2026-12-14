import mongoose from 'mongoose';

/*
 * Audit trail for admin automation (Milestone 5): automatic order confirmations, failed verifications,
 * flagged exceptions, admin resolutions/dismissals, setting changes and manual order status changes.
 * Records whether the action was automatic (system) or manual (admin). Never stores passwords, tokens,
 * addresses, phone numbers or e-mail addresses — only ids, order numbers and short summaries.
 */
export const AUDIT_ACTOR_TYPES = ['system', 'admin'];

const auditLogSchema = new mongoose.Schema(
  {
    action: { type: String, required: true, trim: true, maxlength: 60 }, // e.g. order.auto_confirmed
    actorType: { type: String, enum: AUDIT_ACTOR_TYPES, required: true },
    actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    actorName: { type: String, default: '', maxlength: 80 },
    targetType: { type: String, default: '', maxlength: 30 }, // order | alert | setting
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
