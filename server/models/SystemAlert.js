import mongoose from 'mongoose';
import { ALERT_STATUSES } from './OrderAlert.js';

/*
 * A problem with an automation, the server or its backups (docs/MONITORING.md). One document is one incident:
 *   fingerprint  what is wrong with what ("n8n.workflow_failing:router")
 *   ongoing      the problem was there at the last check. Unique together with the fingerprint, so there is never a second
 *                document for the same ongoing problem, also when an admin has already closed the alert.
 *   status       watching (seen once, not shown yet) or the same states as an order alert
 * It holds counts, dates, order numbers and fixed texts: no customer details, no error messages, no secrets.
 */
export const SEVERITIES = ['low', 'medium', 'high', 'critical'];
export const CATEGORIES = ['assistant', 'automation', 'notifications', 'backup', 'infrastructure'];
export const MAIL_STATES = ['none', 'sending', 'sent', 'failed', 'skipped', 'host'];

const systemAlertSchema = new mongoose.Schema(
  {
    fingerprint: { type: String, required: true, maxlength: 140 },
    signal: { type: String, required: true, maxlength: 60 },
    subject: { type: String, default: '', maxlength: 80 },
    category: { type: String, enum: CATEGORIES, required: true },
    severity: { type: String, enum: SEVERITIES, required: true },
    rank: { type: Number, required: true }, // position in SEVERITIES, for sorting
    title: { type: String, required: true, maxlength: 140 },
    what: { type: String, required: true, maxlength: 600 },
    why: { type: String, required: true, maxlength: 400 },
    action: { type: String, required: true, maxlength: 500 },
    reference: { type: new mongoose.Schema({ label: { type: String, maxlength: 120 }, to: { type: String, maxlength: 200 } }, { _id: false }), default: undefined },
    size: { type: Number, default: 1 }, // how many records are affected
    closedSize: { type: Number },
    status: { type: String, enum: ['watching', ...ALERT_STATUSES], required: true },
    ongoing: { type: Boolean, required: true },
    occurrences: { type: Number, default: 1 }, // checks that saw it
    recurrence: { type: Number, default: 0 }, // earlier incidents with this fingerprint
    firstDetectedAt: { type: Date, required: true },
    lastDetectedAt: { type: Date, required: true },
    acknowledgedAt: { type: Date },
    acknowledgedByName: { type: String, default: '' },
    closedAt: { type: Date },
    closedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    closedByName: { type: String, default: '' },
    closingNote: { type: String, default: '', maxlength: 300 },
    mail: {
      status: { type: String, enum: MAIL_STATES, default: 'none' },
      rank: { type: Number, default: -1 }, // severity the admin was last told about
      sentAt: { type: Date, default: null }, // accepted by Brevo, which is not the same as delivered
      sent: { type: Number, default: 0 },
      failures: { type: Number, default: 0 }, // in a row
      nextAt: { type: Date, default: null }, // no attempt before this
      again: { type: Boolean, default: false }, // it came back after it had ended or was closed
      error: { type: String, default: '', maxlength: 120 },
    },
  },
  { timestamps: true }
);

systemAlertSchema.index({ fingerprint: 1 }, { unique: true, partialFilterExpression: { ongoing: true }, name: 'one_ongoing_incident' });
systemAlertSchema.index({ fingerprint: 1, closedAt: -1 });
systemAlertSchema.index({ ongoing: 1, signal: 1 });
systemAlertSchema.index({ status: 1, rank: -1, lastDetectedAt: -1 });

const SystemAlert = mongoose.model('SystemAlert', systemAlertSchema);
export default SystemAlert;
