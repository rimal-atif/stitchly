import mongoose from 'mongoose';

/* One document ("main"): when n8n and the VM's health check were last heard, and which check is running (docs/MONITORING.md). */
const monitoringStateSchema = new mongoose.Schema(
  {
    _id: { type: String, default: 'main' },
    lastPollAt: { type: Date, default: null },
    pollingSince: { type: Date, default: null }, // start of the current stretch without a gap
    lastReportAt: { type: Date, default: null },
    nextOwnCheckAt: { type: Date, default: null }, // also the lock of that check
    reportLockUntil: { type: Date, default: null },
    mailDay: { type: String, default: '' }, // UTC day of mailCount
    mailCount: { type: Number, default: 0 },
  },
  { timestamps: true, versionKey: false }
);

const MonitoringState = mongoose.model('MonitoringState', monitoringStateSchema);
export default MonitoringState;
