import crypto from 'node:crypto';
import BusinessReport, { REPORT_TYPES } from '../../models/BusinessReport.js';
import { REPORT_RULES } from '../../config/businessReports.js';
import ApiError from '../../utils/ApiError.js';
import { actorOf, audit } from '../auditService.js';
import { calculateReport } from './calculate.js';
import { periodLabel } from './period.js';

/*
 * Making and keeping reports. One document per type and period (unique index); a calculation is claimed with one conditional write
 * before it starts and may only save with its own token, so requests at the same time, repeated polls and an interrupted run can
 * never produce a second report or mix two results.
 */
const DUPLICATE = 11000;
let ready = null;
/** The unique index is what prevents double reports, so nothing is stored without it */
export const prepareReports = () => {
  ready ??= BusinessReport.createIndexes().catch((err) => {
    ready = null;
    throw err;
  });
  return ready;
};

export const findReport = (p) => BusinessReport.findOne({ type: p.type, period: p.key }).lean();
export const reportTarget = (p) => ({ targetType: 'report', targetId: `${p.type}:${p.key}`, targetLabel: periodLabel(p) });

const nameOf = (admin) => (admin ? String(admin.name || 'Admin').slice(0, 80) : '');
const failure = () => Object.assign(new ApiError(503, 'The report could not be calculated. Please try again in a moment.'), { expose: true });
const claimFields = (token, now) => ({ 'generation.token': token, 'generation.lockUntil': new Date(now + REPORT_RULES.generationLockMs) });
const version = (data, admin, now) => ({ data, generatedAt: new Date(now), generatedBy: nameOf(admin), calculationVersion: REPORT_RULES.calculationVersion });

/**
 * The report of a period: calculated now, or the one that already exists.
 * @param admin who asked for it; null = the schedule
 * @returns { report, created } — report.generation.status is "running" when someone else is calculating it right now
 */
export const createReport = async (p, { admin = null, now = Date.now() } = {}) => {
  await prepareReports();
  const token = crypto.randomUUID();
  const id = { type: p.type, period: p.key };
  try {
    await BusinessReport.create({ ...id, from: p.from, to: p.to, generation: { status: 'running', token, lockUntil: new Date(now + REPORT_RULES.generationLockMs), attempts: 1 } });
  } catch (err) {
    if (err?.code !== DUPLICATE) throw err;
    // It exists. Only one that failed, or whose calculation broke off, is calculated again.
    const again = await BusinessReport.updateOne(
      { ...id, $or: [{ 'generation.status': 'failed' }, { 'generation.status': 'running', 'generation.lockUntil': { $lte: new Date(now) } }] },
      { $set: { 'generation.status': 'running', 'generation.error': '', ...claimFields(token, now) }, $inc: { 'generation.attempts': 1 } }
    );
    if (!again.modifiedCount) return { report: await findReport(p), created: false };
  }
  try {
    const data = await calculateReport(p);
    const saved = await BusinessReport.updateOne(
      { ...id, 'generation.token': token },
      { $set: { ...version(data, admin, now), revision: 1, 'generation.status': 'ready', 'generation.lockUntil': null, 'generation.nextAt': null } }
    );
    if (!saved.modifiedCount) return { report: await findReport(p), created: false }; // this run took too long and another one took over
  } catch (err) {
    console.error(`[reports] ${p.type} ${p.key} could not be calculated: ${err?.name || 'Error'}`);
    await BusinessReport.updateOne(
      { ...id, 'generation.token': token },
      { $set: { 'generation.status': 'failed', 'generation.error': 'The figures could not be calculated', 'generation.lockUntil': null, 'generation.nextAt': new Date(now + REPORT_RULES.generationRetryMs) } }
    );
    await audit({ action: 'report.generated', actor: actorOf(admin), ...reportTarget(p), outcome: 'failed', summary: 'The figures could not be calculated.' });
    throw failure();
  }
  await audit({ action: 'report.generated', actor: actorOf(admin), ...reportTarget(p), summary: `The ${p.type} business report was made.` });
  return { report: await findReport(p), created: true };
};

/**
 * Calculates an existing report again for an admin. The version before is always kept, and replacing one that was e-mailed needs
 * `replaceSent`. The shown report does not change until the new one is complete.
 */
export const regenerateReport = async (p, admin, { replaceSent = false, now = Date.now() } = {}) => {
  await prepareReports();
  const old = await findReport(p);
  if (!old) throw new ApiError(404, 'This report does not exist yet');
  if (old.generation.status !== 'ready') {
    const { report, created } = await createReport(p, { admin, now });
    if (!created) throw new ApiError(409, 'This report is being made right now');
    return report;
  }
  if (old.delivery.sentAt && !replaceSent) throw new ApiError(409, 'This report was already e-mailed. Confirm that you want a new version; the e-mailed one is kept.', { confirm: 'replaceSent' });
  if (old.delivery.status === 'sending') throw new ApiError(409, 'This report is being e-mailed right now. Please try again in a minute.');
  if (old.revisions.length >= REPORT_RULES.revisions) throw new ApiError(409, `This report was already made again ${REPORT_RULES.revisions} times`);

  const token = crypto.randomUUID();
  const unchanged = { _id: old._id, revision: old.revision, 'delivery.status': old.delivery.status, 'delivery.token': old.delivery.token };
  const claim = await BusinessReport.updateOne({ ...unchanged, $or: [{ 'generation.lockUntil': null }, { 'generation.lockUntil': { $lte: new Date(now) } }] }, { $set: claimFields(token, now) });
  if (!claim.modifiedCount) throw new ApiError(409, 'This report is being made or e-mailed right now');

  let data;
  try {
    data = await calculateReport(p);
  } catch (err) {
    console.error(`[reports] ${p.type} ${p.key} could not be calculated again: ${err?.name || 'Error'}`);
    await BusinessReport.updateOne({ _id: old._id, 'generation.token': token }, { $set: { 'generation.lockUntil': null } });
    await audit({ action: 'report.regenerated', actor: actorOf(admin), ...reportTarget(p), outcome: 'failed', summary: 'The figures could not be calculated. The report did not change.' });
    throw failure();
  }
  const { revision, generatedAt, generatedBy, calculationVersion } = old;
  const saved = await BusinessReport.updateOne(
    { ...unchanged, 'generation.token': token },
    { $set: { ...version(data, admin, now), revision: revision + 1, 'generation.lockUntil': null }, $push: { revisions: { revision, generatedAt, generatedBy, calculationVersion, data: old.data } } }
  );
  if (!saved.modifiedCount) {
    await BusinessReport.updateOne({ _id: old._id, 'generation.token': token }, { $set: { 'generation.lockUntil': null } });
    throw new ApiError(409, 'This report was e-mailed or changed in the meantime. Nothing was replaced.');
  }
  await audit({ action: 'report.regenerated', actor: actorOf(admin), ...reportTarget(p), summary: `The ${p.type} business report was made again (version ${revision + 1}). Version ${revision} is kept.` });
  return findReport(p);
};

const whole = (value, fallback, max, name) => {
  if (value === undefined || value === '') return fallback;
  const n = Number(value);
  if (typeof value === 'object' || !Number.isInteger(n) || n < 1 || n > max) throw new ApiError(400, `${name} must be a whole number from 1 to ${max}`);
  return n;
};

/** The history, newest period first, without the full figures */
export const listReports = async (query = {}) => {
  const page = whole(query.page, 1, 1000, 'Page');
  const limit = whole(query.limit, 10, 50, 'Limit');
  const type = query.type || '';
  if (type && !REPORT_TYPES.includes(type)) throw new ApiError(400, 'The report type must be daily or weekly');
  const filter = type ? { type } : {};
  const [rows, total] = await Promise.all([
    BusinessReport.find(filter)
      .select('type period from to revision generatedAt generatedBy generation delivery data.overview data.cancellations data.inventory.lowStock data.inventory.outOfStock')
      .sort({ period: -1, type: 1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    BusinessReport.countDocuments(filter),
  ]);
  return { rows, pagination: { page, limit, total, pages: Math.max(1, Math.ceil(total / limit)) } };
};
