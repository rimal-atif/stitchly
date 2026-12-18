import { isDeepStrictEqual } from 'node:util';
import AdminActionConfirmation, { CONFIRMATION_ID } from '../../models/AdminActionConfirmation.js';
import ApiError from '../../utils/ApiError.js';
import { adminAssistantSettings } from '../../config/adminAssistant.js';
import { actorOf, audit, finishAudit, startAudit } from '../auditService.js';
import { ActionDisabledError, actionOf, checkAction, proposeFor } from './actions/registry.js';
import { maskPersonal } from './privacy.js';
import { pick } from './format.js';

/*
 * Confirmations: the only way a change prepared by the assistant is carried out.
 *
 *   pending ──claim (atomic, once)──▶ executing ──▶ succeeded | failed | stale | unverified
 *
 * The claim needs the right id, admin and conversation, status pending and time left, all in one database operation. Two
 * clicks, two tabs or a request repeated after a lost connection therefore run it once; every other request gets the
 * stored result. Nothing resumes by itself: after a restart a pending one still waits for the button, and one that was
 * being carried out is reported as "please check" and never run again.
 */
const LOST_AFTER_MS = 2 * 60 * 1000; // "executing" for longer than this: the server stopped in between

// How the services say "it is no longer what the preview showed"
const CHANGED_CODES = ['CHANGED', 'STOCK_CHANGED', 'PRICE_CHANGED', 'PRODUCT_STATUS_CHANGED', 'CATEGORY_CHANGED'];

const WORDS = {
  executing: ['This action is being carried out right now.', 'Ye kaam abhi ho raha hai.'],
  cancelled: ['You cancelled this action. Nothing was changed.', 'Aap ne ye action cancel kiya. Kuch change nahi hua.'],
  expired: ['This confirmation has expired. Nothing was changed.', 'Is confirmation ka waqt khatam ho gaya. Kuch change nahi hua.'],
  stale: ['This record was changed after the preview, so nothing was done.', 'Preview ke baad ye record change ho gaya tha, is liye kuch nahi kiya gaya.'],
  gone: ['This record no longer exists. Nothing was changed.', 'Ye record ab mojood nahi. Kuch change nahi hua.'],
  nothing: ['Nothing was changed.', 'Kuch change nahi hua.'],
  failed: ['This could not be carried out because of a server error. Nothing was changed.', 'Server error ki wajah se ye nahi ho saka. Kuch change nahi hua.'],
  switched_off: ['This kind of change is switched off at the moment. Nothing was changed.', 'Is qisam ka change abhi band hai. Kuch change nahi hua.'],
  no_log: ['The activity log could not be written, so nothing was changed. Please try again.', 'Activity log save nahi ho saka, is liye kuch change nahi kiya gaya. Dobara koshish karein.'],
  lost: ['The connection was lost while this was being carried out. It will not be repeated. Please check the record before trying again.', 'Is kaam ke dauran connection toot gaya. Ye dobara nahi chalega. Phir koshish se pehle record check karein.'],
  unsure: ['This was carried out, but a step after it failed. Please check the record.', 'Ye ho gaya, lekin is ke baad ka ek step fail hua. Record check karein.'],
  log_incomplete: ['The change was made, but its activity log entry could not be completed. Please check the record.', 'Change ho gaya, lekin activity log mukammal nahi ho saka. Record check karein.'],
};
const say = (key, lang) => pick(lang, ...WORDS[key]);

const statusNow = (c, now) => {
  if (c.status === 'pending' && c.expiresAt.getTime() <= now) return 'expired';
  if (c.status === 'executing' && now - c.startedAt.getTime() > LOST_AFTER_MS) return 'unverified';
  return c.status;
};

/** What the page shows. `expiresIn` is counted on the server, so a wrong clock on the admin's device does not matter. */
export const toConfirmation = (c, lang, now = Date.now()) => {
  const status = statusNow(c, now);
  const fallback = { executing: 'executing', cancelled: 'cancelled', expired: 'expired', unverified: 'lost' }[status];
  return {
    id: c._id,
    status,
    result: c.result || (fallback ? say(fallback, lang) : ''),
    expiresIn: status === 'pending' ? c.expiresAt.getTime() - now : 0,
    finishedAt: c.finishedAt,
    canRenew: ['expired', 'failed'].includes(status),
  };
};

export const createConfirmation = async ({ admin, session, removeAt, proposal, now = Date.now() }) => {
  const { action, targetType, targetId, values, before } = proposal;
  const created = await AdminActionConfirmation.create({ admin: admin._id, session, action, targetType, targetId, values, before, expiresAt: new Date(now + adminAssistantSettings().confirmationMs), removeAt });
  if (actionOf(action).records) await audit({ actor: actorOf(admin), targetType, targetId, targetLabel: proposal.card.target.value, action: 'assistant.preview_created', summary: `${action}: preview created, nothing changed`, details: { confirmationId: created._id, action, before, request: values } });
  return created;
};

/** Every confirmation of a conversation by id, for the cards in it. */
export const confirmationsOf = async (admin, session, ids, lang) =>
  new Map((await AdminActionConfirmation.find({ _id: { $in: ids }, admin: admin._id, session }).lean()).map((c) => [c._id, toConfirmation(c, lang)]));

export const countPending = (admin, session, now = Date.now()) => AdminActionConfirmation.countDocuments({ admin: admin._id, session, status: 'pending', expiresAt: { $gt: new Date(now) } });

export const keepUntil = (session, removeAt) => AdminActionConfirmation.updateMany({ session }, { $set: { removeAt } });

// Unknown, another admin's and another conversation's all look the same
const findOwn = async (admin, session, id) => {
  if (admin?.role !== 'admin') throw new ApiError(403, 'Forbidden: you do not have permission to access this resource');
  const own = typeof id === 'string' && CONFIRMATION_ID.test(id) ? await AdminActionConfirmation.findOne({ _id: id, admin: admin._id, session: session._id }).lean() : null;
  if (!own) throw new ApiError(404, 'Confirmation not found');
  return own;
};

const move = (c, from, set) => AdminActionConfirmation.findOneAndUpdate({ _id: c._id, admin: c.admin, session: c.session, status: from }, { $set: set }, { returnDocument: 'after', runValidators: true }).lean();

const finish = async (c, status, result) => {
  const saved = await move(c, 'executing', { status, result: maskPersonal(result).slice(0, 2000), finishedAt: new Date() });
  if (!saved) throw new Error('confirmation was not executing');
  return saved;
};

/** Carries out a claimed confirmation. @returns { status, result, changed? } ; `changed`: prepare a new preview */
const execute = async (c, admin, lang) => {
  const entry = { actor: actorOf(admin), targetType: c.targetType, targetId: c.targetId };
  const rejected = async (status, result, label = '', cause = 'refused') => {
    await audit({ ...entry, action: 'assistant.action_rejected', targetLabel: label, outcome: 'failed', summary: `${c.action}: ${status === 'stale' ? 'the record changed after the preview' : 'not possible'}`, details: { confirmationId: c._id, action: c.action, cause, reason: maskPersonal(result).slice(0, 300) } });
    return { status, result };
  };

  // Everything is checked again with the record as it is now; the preview is only a description
  let action;
  let record;
  try {
    action = actionOf(c.action);
    checkAction(c.action, c.values);
    record = await action.load(c.targetId);
  } catch (err) {
    if (err instanceof ActionDisabledError) return rejected('failed', say('switched_off', lang));
    console.error(`[admin-assistant] ${c.action} could not be prepared: ${err?.name || 'Error'}`);
    return rejected('failed', say('failed', lang), '', 'error');
  }
  if (!record) return rejected('failed', say('gone', lang));
  const label = action.label(record);
  const stale = action.stale?.(lang) || say('stale', lang);
  if (!isDeepStrictEqual(JSON.parse(JSON.stringify(action.version(record))), JSON.parse(JSON.stringify(c.before)))) return { ...(await rejected('stale', stale, label)), changed: true };
  const reason = action.blocked(record, c.values, lang);
  if (reason) return rejected('failed', reason, label);

  // The audit record comes first: without it nothing is changed, and an interrupted change leaves a visible trace
  const before = action.snapshot(record);
  const details = { confirmationId: c._id, before, ...(action.affected ? { affected: action.affected(record) } : {}), ...(action.request ? { request: action.request(record, c.values) } : {}) };
  let log;
  try {
    log = await startAudit({ ...entry, action: `assistant.${c.action}`, targetLabel: label, summary: `${c.action} confirmed`, details });
  } catch (err) {
    console.error(`[admin-assistant] no audit record, nothing changed: ${err?.name || 'Error'}`);
    return { status: 'failed', result: say('no_log', lang) };
  }

  let failure = null;
  let written;
  try {
    written = await action.run(record, c.values, { admin, unchangedSince: c.before.updatedAt, expected: c.before });
  } catch (err) {
    failure = err;
  }
  // The result is what the database says now, not what was asked for
  let after = null;
  try {
    after = await action.load(c.targetId);
  } catch { /* reported as not verified below */ }
  const unchanged = after && isDeepStrictEqual(action.snapshot(after), before);

  let out;
  if (!failure && after && action.done(after, c.values, record, written)) out = { status: 'succeeded', result: action.success(after, c.values, lang, written) };
  else if (failure instanceof ApiError && failure.statusCode < 500) {
    out = CHANGED_CODES.includes(failure.details?.code) ? { status: 'stale', result: stale, changed: true } : { status: 'failed', cause: 'refused', result: `${failure.message.replace(/\.?$/, '.')} ${say('nothing', lang)}` };
  } else if (failure && unchanged) out = { status: 'failed', cause: 'error', result: say('failed', lang) };
  else out = { status: 'unverified', result: after ? action.unfinished?.(after, lang) || say('unsure', lang) : say('lost', lang) };
  if (failure && out.status !== 'stale') console.error(`[admin-assistant] ${c.action} did not complete: ${failure.name} ${failure.statusCode || ''}`);

  const closing = { outcome: out.status === 'succeeded' ? 'success' : 'failed', summary: `${c.action}: ${out.status}`, details: { ...details, after: after ? action.snapshot(after) : null, result: out.status, ...(out.status === 'succeeded' ? {} : { cause: out.cause, reason: maskPersonal(out.result).slice(0, 300) }) } };
  try {
    await finishAudit(log, closing).catch(() => finishAudit(log, closing));
  } catch (err) {
    console.error(`[admin-assistant] audit record not completed: ${err?.name || 'Error'}`);
    if (out.status === 'succeeded') out = { status: 'unverified', result: `${out.result} ${say('log_incomplete', lang)}` };
  }
  return out;
};

/**
 * The admin pressed "Confirm Action".
 * @returns { confirmation, fresh } — `fresh` is proposeFor()'s result when the record had changed
 */
export const confirmAction = async (admin, session, id) => {
  const { lang } = session;
  const own = await findOwn(admin, session, id);
  const claimed = own.status === 'pending' && (await AdminActionConfirmation.findOneAndUpdate(
    { _id: own._id, admin: admin._id, session: session._id, status: 'pending', expiresAt: { $gt: new Date() } },
    { $set: { status: 'executing', startedAt: new Date() } },
    { returnDocument: 'after' }
  ).lean());
  // Used, cancelled, expired or just taken by another request: only report what became of it
  if (!claimed) return { confirmation: toConfirmation(await findOwn(admin, session, id), lang) };

  const { status, result, changed } = await execute(claimed, admin, lang);
  const confirmation = toConfirmation(await finish(claimed, status, result), lang);
  return { confirmation, fresh: changed ? await proposeFor(own.action, own.targetId, own.values, lang) : null };
};

/** The admin pressed "Cancel". One that was already used or has expired stays as it is. */
export const cancelAction = async (admin, session, id) => {
  const own = await findOwn(admin, session, id);
  const cancelled = statusNow(own, Date.now()) === 'pending' && (await move(own, 'pending', { status: 'cancelled', finishedAt: new Date() }));
  return { confirmation: toConfirmation(cancelled || (await findOwn(admin, session, id)), session.lang) };
};

/** A new preview for one that was not carried out (expired or failed). Only reads the shop's data. */
export const renewAction = async (admin, session, id) => {
  const own = await findOwn(admin, session, id);
  if (!toConfirmation(own, session.lang).canRenew) throw new ApiError(409, 'A new preview is only possible for an action that was not carried out');
  try {
    checkAction(own.action, own.values);
  } catch (err) {
    throw err instanceof ActionDisabledError ? new ApiError(409, say('switched_off', session.lang)) : err;
  }
  return { fresh: await proposeFor(own.action, own.targetId, own.values, session.lang) };
};
