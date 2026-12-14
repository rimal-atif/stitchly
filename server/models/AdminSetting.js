import mongoose from 'mongoose';

/*
 * Persistent admin settings (Milestone 5 — admin smart automation). One document per key; today only
 * key "automation" exists (see services/automationSettingsService.js for the defaults and validation).
 * Changes are made only through the admin API and every change is written to the audit log.
 */
const adminSettingSchema = new mongoose.Schema(
  {
    key: { type: String, required: true, unique: true, trim: true, maxlength: 60 },
    value: { type: mongoose.Schema.Types.Mixed, default: {} },
    version: { type: Number, default: 0 }, // compare-and-set: two admins saving at once cannot overwrite each other silently
    updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
    updatedByName: { type: String, default: '' },
  },
  { timestamps: true, minimize: false }
);

const AdminSetting = mongoose.model('AdminSetting', adminSettingSchema);
export default AdminSetting;
