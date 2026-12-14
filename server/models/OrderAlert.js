import mongoose from 'mongoose';

/*
 * "Needs attention" alerts for orders (Milestone 5 — exception & risk detection).
 * Produced only by deterministic rules in services/orderRiskService.js. One alert per (order, rule): the unique
 * index makes repeated scans idempotent. An alert never changes the order itself; the admin reviews, resolves
 * or dismisses it, and a dismissed alert is not raised again for the same order and rule.
 */
export const ALERT_PRIORITIES = ['low', 'medium', 'high'];
export const ALERT_STATUSES = ['open', 'resolved', 'dismissed', 'auto_resolved'];

const orderAlertSchema = new mongoose.Schema(
  {
    order: { type: mongoose.Schema.Types.ObjectId, ref: 'Order', required: true },
    orderNumber: { type: String, required: true },
    customer: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    rule: { type: String, required: true, maxlength: 40 },
    priority: { type: String, enum: ALERT_PRIORITIES, required: true },
    title: { type: String, required: true, maxlength: 120 },
    reason: { type: String, required: true, maxlength: 600 },
    recommendedAction: { type: String, default: '', maxlength: 400 },
    evidence: { type: mongoose.Schema.Types.Mixed }, // numbers / order numbers only, no personal details
    status: { type: String, enum: ALERT_STATUSES, default: 'open' },
    firstDetectedAt: { type: Date, default: Date.now },
    lastDetectedAt: { type: Date, default: Date.now },
    closedAt: { type: Date },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    closedByName: { type: String, default: '' },
    closingNote: { type: String, default: '', maxlength: 300 },
  },
  { timestamps: true }
);

orderAlertSchema.index({ order: 1, rule: 1 }, { unique: true });
orderAlertSchema.index({ status: 1, priority: 1, lastDetectedAt: -1 });

const OrderAlert = mongoose.model('OrderAlert', orderAlertSchema);
export default OrderAlert;
