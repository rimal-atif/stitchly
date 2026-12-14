import AdminSetting from '../models/AdminSetting.js';
import ApiError from '../utils/ApiError.js';
import { audit, actorOf } from './auditService.js';

/*
 * Admin automation settings (Milestone 5), stored in MongoDB (AdminSetting, key "automation").
 *
 * DEFAULTS (used until an admin saves the settings):
 *   autoConfirm.enabled            false — the existing manual confirmation workflow continues until an admin
 *                                  switches automatic confirmation on in Admin → Automation → Settings.
 *   risk.duplicateWindowMinutes    30    — similar orders by one customer within this window are flagged
 *   risk.pendingAlertHours         24    — a Pending order older than this is flagged (Medium at 3×)
 *   risk.cancellationThreshold     3     — cancelled orders in 30 days before an open order is flagged
 *   risk.largeOrderAmount          50000 — PKR; a first order at or above this is flagged (Low)
 *   inventory.periodDays           30    — sales history used for velocity
 *   inventory.targetCoverageDays   30    — restock recommendation aims for this many days of stock
 *   inventory.lowCoverageDays      7     — products running out within this many days are High priority
 *   inventory.fastSellingPerDay    0.5   — units/day (and at least 5 units) to count as fast-selling
 */
export const SETTINGS_KEY = 'automation';

export const DEFAULT_SETTINGS = Object.freeze({
  autoConfirm: { enabled: false },
  risk: { duplicateWindowMinutes: 30, pendingAlertHours: 24, cancellationThreshold: 3, largeOrderAmount: 50000 },
  inventory: { periodDays: 30, targetCoverageDays: 30, lowCoverageDays: 7, fastSellingPerDay: 0.5 },
});

// [min, max, integer?]
const RANGES = {
  'risk.duplicateWindowMinutes': [5, 1440, true],
  'risk.pendingAlertHours': [1, 720, true],
  'risk.cancellationThreshold': [2, 50, true],
  'risk.largeOrderAmount': [1000, 10000000, true],
  'inventory.periodDays': [7, 180, true],
  'inventory.targetCoverageDays': [7, 180, true],
  'inventory.lowCoverageDays': [1, 60, true],
  'inventory.fastSellingPerDay': [0.05, 100, false],
};

const merge = (value = {}) => ({
  autoConfirm: { ...DEFAULT_SETTINGS.autoConfirm, ...(value.autoConfirm || {}) },
  risk: { ...DEFAULT_SETTINGS.risk, ...(value.risk || {}) },
  inventory: { ...DEFAULT_SETTINGS.inventory, ...(value.inventory || {}) },
});

/** Current settings (defaults filled in) + metadata. */
export const getAutomationSettings = async () => {
  const doc = await AdminSetting.findOne({ key: SETTINGS_KEY }).lean();
  return {
    ...merge(doc?.value),
    meta: { saved: Boolean(doc), version: doc?.version ?? 0, updatedAt: doc?.updatedAt || null, updatedByName: doc?.updatedByName || '' },
  };
};

/**
 * Validates a partial change ({ autoConfirm: { enabled }, risk: {...}, inventory: {...} }). Unknown keys and
 * out-of-range values are rejected (400), never silently clamped.
 */
export const validateSettingsInput = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) throw new ApiError(400, 'Settings must be an object');
  const errors = {};
  const out = {};
  for (const [group, values] of Object.entries(body)) {
    if (group === 'expectedVersion') continue;
    if (!['autoConfirm', 'risk', 'inventory'].includes(group) || !values || typeof values !== 'object' || Array.isArray(values)) {
      errors[group] = 'Unknown setting';
      continue;
    }
    for (const [key, raw] of Object.entries(values)) {
      const path = `${group}.${key}`;
      if (path === 'autoConfirm.enabled') {
        if (typeof raw !== 'boolean') errors[path] = 'Must be true or false';
        else (out.autoConfirm ||= {}).enabled = raw;
        continue;
      }
      const range = RANGES[path];
      if (!range) {
        errors[path] = 'Unknown setting';
        continue;
      }
      const [min, max, int] = range;
      const n = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : NaN;
      if (!Number.isFinite(n) || n < min || n > max || (int && !Number.isInteger(n))) errors[path] = `Must be ${int ? 'a whole number' : 'a number'} from ${min} to ${max}`;
      else (out[group] ||= {})[key] = n;
    }
  }
  if (Object.keys(errors).length) throw new ApiError(400, Object.values(errors)[0], errors);
  if (!Object.keys(out).length) throw new ApiError(400, 'Nothing to change');
  return out;
};

/**
 * Saves a change. expectedVersion (optional) makes it compare-and-set: if another admin saved in between,
 * nothing is written and 409 is returned. The change (before → after, changed keys only) is audited.
 */
export const updateAutomationSettings = async (admin, body) => {
  const change = validateSettingsInput(body);
  const current = await AdminSetting.findOne({ key: SETTINGS_KEY }).lean();
  const version = current?.version ?? 0;
  if (body.expectedVersion !== undefined && Number(body.expectedVersion) !== version) {
    throw new ApiError(409, 'These settings were just changed by someone else. Please reload them.', { code: 'SETTINGS_CHANGED' });
  }
  const before = merge(current?.value);
  const after = merge({
    autoConfirm: { ...before.autoConfirm, ...(change.autoConfirm || {}) },
    risk: { ...before.risk, ...(change.risk || {}) },
    inventory: { ...before.inventory, ...(change.inventory || {}) },
  });
  const diff = [];
  for (const g of Object.keys(after)) for (const k of Object.keys(after[g])) if (before[g][k] !== after[g][k]) diff.push({ setting: `${g}.${k}`, from: before[g][k], to: after[g][k] });

  const filter = current ? { key: SETTINGS_KEY, version } : { key: SETTINGS_KEY };
  try {
    const res = await AdminSetting.findOneAndUpdate(
      filter,
      { $set: { value: after, updatedBy: admin._id, updatedByName: String(admin.name || 'Admin').slice(0, 80) }, $inc: { version: 1 } },
      { upsert: !current, returnDocument: 'after' }
    );
    if (!res) throw new ApiError(409, 'These settings were just changed by someone else. Please reload them.', { code: 'SETTINGS_CHANGED' });
  } catch (err) {
    if (err?.code === 11000) throw new ApiError(409, 'These settings were just changed by someone else. Please reload them.', { code: 'SETTINGS_CHANGED' });
    throw err;
  }
  if (diff.length) {
    await audit({
      action: 'settings.updated',
      actor: actorOf(admin),
      targetType: 'setting',
      targetLabel: SETTINGS_KEY,
      summary: diff.map((d) => `${d.setting}: ${d.from} → ${d.to}`).join('; '),
      details: { changes: diff },
    });
  }
  return getAutomationSettings();
};
