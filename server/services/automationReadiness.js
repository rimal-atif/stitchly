/*
 * Index readiness for automation.
 *
 * Duplicate prevention (unique eventId) and replay protection (unique nonce) only work if their unique indexes
 * really exist. Mongoose builds indexes in the background and may not have finished — or may be switched off —
 * so this module builds them EXPLICITLY and verifies them before the automation API is allowed to answer.
 *
 *   ensureAutomationIndexes()  awaits AutomationEvent.createIndexes() and AutomationNonce.createIndexes()
 *                              (both only ADD missing indexes; nothing is dropped or rebuilt), then checks that the
 *                              required unique indexes are present, then applies the retention rule to legacy records.
 *   isAutomationReady()        true once that succeeded. Until then /api/automation/* answers 503.
 *   whenAutomationSettled()    resolves when the current attempt has finished (used to avoid racing start-up).
 *
 * Failure (e.g. existing duplicate event ids prevent the unique index) is logged and leaves only the automation
 * API unavailable; the rest of Stitchly keeps working. The automation middleware tries again at most once per
 * RETRY_MS, so the API recovers on its own once the cause is fixed.
 */
import mongoose from 'mongoose';
import AutomationEvent, { FINAL_STATUSES } from '../models/AutomationEvent.js';
import AutomationNonce from '../models/AutomationNonce.js';
import { getEventStoreConfig } from '../config/automation.js';

const RETRY_MS = 30_000;
const state = { ready: false, inFlight: null, lastAttemptAt: 0, lastError: '' };

const log = (...args) => {
  if (process.env.NODE_ENV !== 'test') console.log('[automation]', ...args);
};

const hasUniqueIndex = (indexes, field) => indexes.some((i) => i.unique === true && Object.keys(i.key).length === 1 && i.key[field] === 1);
const hasTtlIndex = (indexes, field) => indexes.some((i) => i.key[field] === 1 && Number.isFinite(i.expireAfterSeconds));

/**
 * Retention rule for records written before this rule existed (or by any path that missed it):
 *   - an unresolved event must never carry expiresAt (the TTL index would delete it)
 *   - a sent (or superseded) event without expiresAt gets one (acknowledgedAt/updatedAt + retention)
 * Both are no-ops on correct data.
 */
const applyRetentionRule = async () => {
  const { retentionDays } = getEventStoreConfig();
  const unsafe = await AutomationEvent.updateMany({ status: { $nin: FINAL_STATUSES }, expiresAt: { $exists: true } }, { $unset: { expiresAt: '' } });
  const missing = await AutomationEvent.updateMany({ status: { $in: FINAL_STATUSES }, expiresAt: { $exists: false } }, [
    { $set: { expiresAt: { $dateAdd: { startDate: { $ifNull: ['$acknowledgedAt', '$updatedAt'] }, unit: 'day', amount: retentionDays } } } },
  ], { updatePipeline: true });
  if (unsafe.modifiedCount || missing.modifiedCount) {
    log(`retention corrected: ${unsafe.modifiedCount} unresolved event(s) protected from expiry, ${missing.modifiedCount} sent event(s) given an expiry.`);
  }
};

const attempt = async () => {
  state.lastAttemptAt = Date.now();
  try {
    if (mongoose.connection.readyState !== 1) throw new Error('MongoDB is not connected');
    await AutomationEvent.createIndexes();
    await AutomationNonce.createIndexes();

    const eventIndexes = await AutomationEvent.collection.indexes();
    const nonceIndexes = await AutomationNonce.collection.indexes();
    const missing = [];
    if (!hasUniqueIndex(eventIndexes, 'eventId')) missing.push('unique automationevents.eventId');
    if (!hasUniqueIndex(nonceIndexes, 'nonce')) missing.push('unique automationnonces.nonce');
    if (missing.length) throw new Error(`required index missing: ${missing.join(', ')}`);
    if (!hasTtlIndex(eventIndexes, 'expiresAt') || !hasTtlIndex(nonceIndexes, 'expiresAt')) {
      log('warning: a TTL index is missing — old records will not be cleaned up automatically.');
    }

    await applyRetentionRule();
    state.ready = true;
    state.lastError = '';
    return true;
  } catch (err) {
    state.ready = false;
    state.lastError = String(err?.message || err).slice(0, 300);
    if (process.env.NODE_ENV !== 'test' || process.env.AUTOMATION_LOG_READINESS === 'true') {
      console.error(`[automation] automation API unavailable — indexes could not be guaranteed: ${state.lastError}`);
    }
    return false;
  } finally {
    state.inFlight = null;
  }
};

/** Builds and verifies the indexes. Concurrent callers share one attempt. Never throws. */
export const ensureAutomationIndexes = () => {
  if (state.ready) return Promise.resolve(true);
  if (!state.inFlight) state.inFlight = attempt();
  return state.inFlight;
};

export const isAutomationReady = () => state.ready;

/** Waits (at most maxWaitMs) for an attempt that is already running. */
export const whenAutomationSettled = async (maxWaitMs = 5000) => {
  if (!state.inFlight) return state.ready;
  let timer;
  const timeout = new Promise((resolve) => { timer = setTimeout(() => resolve(state.ready), maxWaitMs); });
  const result = await Promise.race([state.inFlight, timeout]);
  clearTimeout(timer);
  return result;
};

/**
 * Used by the automation middleware: ready -> true. Otherwise waits for a running attempt, or starts a new one if
 * the last attempt is older than RETRY_MS. Returns the readiness after that.
 */
export const checkAutomationReadiness = async () => {
  if (state.ready) return true;
  if (state.inFlight) return whenAutomationSettled();
  if (Date.now() - state.lastAttemptAt >= RETRY_MS) return ensureAutomationIndexes();
  return false;
};
