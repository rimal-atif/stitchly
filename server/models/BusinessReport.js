import mongoose from 'mongoose';

/*
 * One daily or weekly business report (docs/BUSINESS-REPORTS.md). The unique index on type + period is its identity: however often
 * a report is asked for, there is one document per business day or week. It holds totals, product and category names only, no
 * customer details.
 *
 *   generation  running | ready | failed. A ready report that is being made again keeps its data until the new one is complete.
 *   delivery    none     not meant to be e-mailed
 *               waiting  to be sent at nextAt (error says why it was not sent yet)
 *               sending  claimed by one attempt
 *               sent     accepted by Brevo, which is not the same as delivered to the inbox
 *               failed   given up, or the result is unknown; never repeated by itself
 *   revisions   earlier versions after a regeneration. The e-mailed one (delivery.revision) is always kept.
 */
export const REPORT_TYPES = ['daily', 'weekly'];
export const DELIVERY_STATES = ['none', 'waiting', 'sending', 'sent', 'failed'];

const versionFields = {
  generatedAt: { type: Date },
  calculationVersion: { type: Number },
  generatedBy: { type: String, default: '', maxlength: 80 }, // '' = the schedule
  data: { type: mongoose.Schema.Types.Mixed },
};

const businessReportSchema = new mongoose.Schema(
  {
    type: { type: String, enum: REPORT_TYPES, required: true },
    period: { type: String, required: true, match: /^\d{4}-\d{2}-\d{2}$/ }, // the day, or the Monday of the week, in Pakistan
    from: { type: Date, required: true },
    to: { type: Date, required: true }, // excluded
    revision: { type: Number, default: 0 },
    ...versionFields,
    generation: {
      status: { type: String, enum: ['running', 'ready', 'failed'], required: true },
      token: { type: String, default: '' }, // of the calculation that may save its result
      lockUntil: { type: Date, default: null },
      attempts: { type: Number, default: 0 },
      nextAt: { type: Date, default: null },
      error: { type: String, default: '', maxlength: 160 },
    },
    delivery: {
      status: { type: String, enum: DELIVERY_STATES, default: 'none' },
      token: { type: String, default: '' },
      attempts: { type: Number, default: 0 }, // refused ones; a used-up quota is not an attempt
      lastAttemptAt: { type: Date, default: null },
      nextAt: { type: Date, default: null },
      sentAt: { type: Date, default: null },
      revision: { type: Number, default: null }, // the version that was e-mailed
      error: { type: String, default: '', maxlength: 160 },
    },
    revisions: { type: [new mongoose.Schema({ revision: Number, ...versionFields }, { _id: false })], default: [] },
  },
  { timestamps: true, versionKey: false, minimize: false }
);

businessReportSchema.index({ type: 1, period: -1 }, { unique: true, name: 'one_report_per_period' });

const BusinessReport = mongoose.model('BusinessReport', businessReportSchema);
export default BusinessReport;
