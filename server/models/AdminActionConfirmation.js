import crypto from 'node:crypto';
import mongoose from 'mongoose';

/*
 * One change the Admin Assistant has prepared and the admin may confirm, once, within a few minutes.
 *   _id      256 random bits: it cannot be guessed, and it is useless without the admin and the conversation it belongs to
 *   values   the checked new values; the browser never sends them back, so there is nothing to tamper with
 *   before   the parts of the record the preview was based on; any difference at confirmation refuses the change
 *   status   pending → executing → succeeded | failed | stale | unverified,  or pending → cancelled | expired
 *            Only "pending" can be claimed, so a confirmation that was started is never started again, whatever happened.
 * It holds no customer details. MongoDB removes it together with its conversation (removeAt).
 */
export const CONFIRMATION_STATUSES = ['pending', 'executing', 'succeeded', 'failed', 'stale', 'unverified', 'cancelled', 'expired'];
export const newConfirmationId = () => crypto.randomBytes(32).toString('base64url');
export const CONFIRMATION_ID = /^[\w-]{43}$/;

const adminActionConfirmationSchema = new mongoose.Schema(
  {
    _id: { type: String, default: newConfirmationId },
    admin: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    session: { type: mongoose.Schema.Types.ObjectId, ref: 'AdminChatSession', required: true },
    action: { type: String, required: true, maxlength: 60 },
    targetType: { type: String, required: true, maxlength: 30 },
    targetId: { type: String, required: true, match: /^[a-f\d]{24}$/ },
    values: { type: mongoose.Schema.Types.Mixed, default: {} },
    before: { type: mongoose.Schema.Types.Mixed, required: true },
    status: { type: String, enum: CONFIRMATION_STATUSES, default: 'pending', required: true },
    expiresAt: { type: Date, required: true }, // last moment it can be confirmed
    startedAt: { type: Date, default: null },
    finishedAt: { type: Date, default: null },
    result: { type: String, default: '', maxlength: 2000 }, // what happened, in words
    removeAt: { type: Date, required: true },
  },
  { timestamps: true, minimize: false }
);

adminActionConfirmationSchema.index({ session: 1, admin: 1, status: 1 });
adminActionConfirmationSchema.index({ removeAt: 1 }, { expireAfterSeconds: 0 });

const AdminActionConfirmation = mongoose.model('AdminActionConfirmation', adminActionConfirmationSchema);
export default AdminActionConfirmation;
